/* public/libraries/apps/finance/chart.js
 *
 * The cash chart (docs/architecture/financials-app.md): what is in the bank above, what came in and went out under it,
 * on one line of days, weeks or months. Solid is certain, pale and dashed is expected; the line between them is today.
 * Balance and movement have a plot each: they are different sizes, and one scale would hide the smaller. The server adds
 * up every point; pressing one opens the records it is made of (`cash_items`), read from the same question.
 */
(function(){
  'use strict';
  const core = window.FirstMateFinance;
  if (!core) return;
  const { t, clean, obj, arr, num, esc, ui, money, minus, dateLabel, dateNear, monthLabel, dayKey, addDays } = core;

  // ---- The days on show ------------------------------------------------------------------------------------

  /** How far back and ahead each view looks, in its own steps. */
  const GRAINS = {
    day:{ back:14, ahead:16, label:() => t('grain_day', 'Day') },
    week:{ back:6, ahead:9, label:() => t('grain_week', 'Week') },
    month:{ back:5, ahead:6, label:() => t('grain_month', 'Month') }
  };
  /** The first day of the week where this person is: 0 is Sunday. */
  function weekStart(){
    try { const where = new Intl.Locale(core.locale() || navigator.language), info = where.getWeekInfo?.() || where.weekInfo; return num(info?.firstDay || 7) % 7; } catch (_) { return 0; }
  }
  /** The days asked for. `moved` counts half windows, so a step keeps half of what was there. */
  function span(grain, moved = 0){
    const { back, ahead } = GRAINS[grain], count = back + ahead + 1, shift = moved * Math.round(count / 2) - back, now = new Date();
    if (grain === 'month') return { from:dayKey(new Date(now.getFullYear(), now.getMonth() + shift, 1)), through:dayKey(new Date(now.getFullYear(), now.getMonth() + shift + count, 0)) };
    const step = grain === 'week' ? 7 : 1, start = addDays(dayKey(now), (grain === 'week' ? -((now.getDay() - weekStart() + 7) % 7) : 0) + shift * step);
    return { from:start, through:addDays(start, count * step - 1) };
  }
  const question = (grain, moved) => core.queryName('cashflow', { ...span(grain, moved), today:dayKey(), grain });
  /** What a point covers, in words. */
  function pointLabel(point){
    if (point.from === point.through) return dateNear(point.from, { weekday:true });
    if (point.from.slice(0, 7) === point.through.slice(0, 7) && point.from.endsWith('-01') && addDays(point.through, 1).endsWith('-01')) return monthLabel(point.from);
    return `${dateNear(point.from)} \u2013 ${dateNear(point.through)}`;
  }
  const daysFrom = (from, to) => Math.round((new Date(`${to}T12:00:00`) - new Date(`${from}T12:00:00`)) / 86400000);

  // ---- Scales ----------------------------------------------------------------------------------------------

  /** A round step that divides `size` into about `parts`. */
  function stepFor(size, parts){
    const raw = Math.max(size, 100) / parts, unit = 10 ** Math.floor(Math.log10(raw));
    return [1, 2, 2.5, 5, 10].find((times) => times * unit >= raw) * unit;
  }
  /** From the lowest to a little over the highest, always with zero; the lines are at the round amounts between. */
  function scale(low, high, parts){
    const size = Math.max(high - low, 100), step = stepFor(size, parts), min = low < 0 ? low - size * .08 : 0, max = high + size * .12, ticks = [];
    for (let at = Math.ceil(min / step) * step; at <= max; at += step) ticks.push(Math.round(at) || 0);
    return { min, max, ticks, at:(value) => (max - value) / (max - min) };
  }

  // Balance has the upper part of the plot, movement the lower; without a known balance movement has all of it.
  const TOP = 42, UNDER = 53, ALONE = 6;

  function mount(host, ctx){
    const place = { grain:GRAINS[ctx.params.grain] ? ctx.params.grain : 'week', moved:0 };
    host.innerHTML = `<div class="fmf-chart" data-chart><div class="fmf-chart-head" data-head></div><div class="fmf-chart-body" data-body></div><div class="fmf-chart-tip" data-tip aria-hidden="true"></div></div>`;
    const head = host.querySelector('[data-head]'), body = host.querySelector('[data-body]'), tip = host.querySelector('[data-tip]');
    const data = ctx.data;
    let asked = question(place.grain, place.moved), kept = null, keptAs = '', every = 1, focused = -1, dead = false;
    const watch = data.watch([asked], draw);
    const points = () => arr(kept?.points);
    /** Not known before the day a balance was given, or with pay in it this person may not see: null, and never drawn as zero. */
    const has = (point) => point.balance_cents !== null && point.balance_cents !== undefined;
    const balanced = () => points().some(has);
    /** Every balance on show, the one the line starts from first. */
    const balances = () => [...(clean(kept.opening_on) ? [num(kept.opening_cents)] : []), ...points().filter(has).map((point) => num(point.balance_cents))];
    const currency = () => clean(kept?.currency) || 'USD';

    function drawHead(){
      const now = !place.moved, step = (by, label, icon) => ui.iconButton({ label, icon, attrs:`data-move="${by}"` });
      ui.patch(head, `${ctx.params.widget ? '' : `<h2>${esc(t('cash', 'Cash'))}</h2>`}
        <span class="fmf-legend"><span class="in"><i></i>${esc(t('cash_in', 'In'))}</span><span class="out"><i></i>${esc(t('cash_out', 'Out'))}</span>${balanced() ? `<span class="balance"><i></i>${esc(t('balance', 'Balance'))}</span>` : ''}<span class="next"><i></i>${esc(t('expected', 'Expected'))}</span>${now && num(obj(kept?.totals).late_in_cents) ? `<button type="button" class="fmf-link late" data-key="late" data-late${core.tip(t('late_not_counted_tip', 'Late money has no expected day, so it is not in the chart'))}>${esc(t('late_not_counted', '{amount} overdue, not counted', { amount:core.moneyShort(kept.totals.late_in_cents, currency()) }))}</button>` : ''}</span>
        <span class="fms-gap"></span>
        <span class="fmf-chart-move">${step(-1, t('earlier', 'Earlier'), 'fa-chevron-left')}${ui.button({ label:t('today', 'Today'), tone:'quiet', attrs:'data-move="0"', disabled:now })}${step(1, t('later', 'Later'), 'fa-chevron-right')}</span>
        ${ui.segments(Object.entries(GRAINS).map(([id, grain]) => ({ id, label:grain.label() })), place.grain, { attr:'data-grain', label:t('period', 'Period') })}`);
    }

    const pct = (value) => `${Math.round(value * 1000) / 1000}%`;
    function plotHtml(){
      const list = points(), count = list.length, today = clean(kept.today) || dayKey(), code = currency(), hasBalance = balanced(), under = hasBalance ? UNDER : ALONE;
      const known = balances(), least = Math.max(0, ...known.map(Math.abs)) >= 1000000, most = Math.max(...list.flatMap((point) => [num(point.in_cents) + num(point.in_expected_cents), num(point.out_cents) + num(point.out_expected_cents)]));
      const axis = (cents, compact) => { const words = core.money(Math.abs(cents), code, compact ? { notation:'compact', maximumFractionDigits:1, minimumFractionDigits:0 } : { maximumFractionDigits:0, minimumFractionDigits:0 }); return cents < 0 ? `\u2212${words}` : words; };
      // ---- Balance: at the end of each point, so a day falls between two of them.
      const xOf = (day) => { const on = list.findIndex((point) => point.from <= day && day <= point.through); return on < 0 ? null : (on + (daysFrom(list[on].from, day) + 1) / (daysFrom(list[on].from, list[on].through) + 1)) / count * 100; };
      const upper = scale(Math.min(0, ...known), Math.max(0, ...known), 3), y = (cents) => upper.at(cents) * TOP;
      const at = list.findIndex((point) => point.from <= today && today <= point.through), past = count && today > list[count - 1].through;
      const todayX = xOf(today), startX = clean(kept.opening_on) ? xOf(clean(kept.opening_on)) ?? 0 : null;
      const line = [...(startX === null ? [] : [[startX, y(num(kept.opening_cents))]]), ...list.flatMap((point, index) => (has(point) && (index + 1) / count * 100 > (startX ?? -1) ? [[(index + 1) / count * 100, y(num(point.balance_cents))]] : []))];
      const nowKnown = todayX !== null && startX !== null && kept.balance_today_cents !== undefined && kept.balance_today_cents !== null, now = nowKnown ? [todayX, y(num(kept.balance_today_cents))] : null;
      const limit = past ? 101 : todayX === null ? -1 : todayX - .001;
      const sure = [...line.filter(([x]) => x <= limit), ...(now ? [now] : [])], next = past ? [] : [...(now ? [now] : sure.slice(-1)), ...line.filter(([x]) => x > limit)];
      const path = (route) => (route.length > 1 ? `M${route.map(([x, top]) => `${x.toFixed(3)} ${top.toFixed(3)}`).join('L')}` : 'M0 0');
      const whole = [...sure, ...next], area = whole.length > 1 ? `${path(whole)}L${whole.at(-1)[0].toFixed(3)} ${y(0).toFixed(3)}L${whole[0][0].toFixed(3)} ${y(0).toFixed(3)}Z` : 'M0 0';
      // Only a low that is still to come can be done something about.
      const last = num(list[count - 1].balance_cents), low = list.reduce((least_, point, index) => (has(point) && point.through >= today && (least_ < 0 || num(point.balance_cents) < num(list[least_].balance_cents)) ? index : least_), -1), dips = low >= 0 && num(list[low].balance_cents) < 0;
      // ---- Movement: in over the line, out under it, on one scale.
      const over = Math.max(0, ...list.map((point) => num(point.in_cents) + num(point.in_expected_cents))), below = Math.max(0, ...list.map((point) => num(point.out_cents) + num(point.out_expected_cents)));
      const lower = scale(-below, over, 3), size = 100 - under, zero = under + lower.at(0) * size, high = (cents) => num(cents) / (lower.max - lower.min) * size;
      const bar = (kind, sureCents, nextCents) => {
        const a = high(sureCents), b = high(nextCents), side = kind === 'in' ? 'bottom' : 'top', from = kind === 'in' ? 100 - zero : zero;
        return `${a ? `<i class="${kind} sure${b ? '' : ' end'}" data-key="${kind}-sure" style="${side}:calc(${pct(from)} + 1px);height:${pct(a)}"></i>` : ''}${b ? `<i class="${kind} next end" data-key="${kind}-next" style="${side}:calc(${pct(from + a)} + ${a ? 3 : 1}px);height:${pct(b)}"></i>` : ''}`;
      };
      const grid = (part, ticks, top, compact, strong) => ticks.map((tick) => `<span class="fmf-chart-line${tick === strong ? ' zero' : ''}" data-key="line-${part}-${tick}" style="top:${pct(top(tick))}"><b>${esc(axis(tick, compact))}</b></span>`).join('');
      if (focused < 0 || focused >= count) focused = Math.max(0, at);
      const drawnAs = `${place.grain}${place.moved}`;
      return `<div class="fmf-chart-plot" data-plot data-key="plot">
        ${hasBalance ? grid('balance', upper.ticks, y, least, 0) : ''}${grid('moves', lower.ticks, (tick) => under + lower.at(tick) * size, most >= 1000000, 0)}
        <div class="fmf-chart-area" data-key="area">
          ${hasBalance ? `<svg class="fmf-chart-svg" data-key="svg-${drawnAs}" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><path class="wash" d="${area}"/><path class="sure" d="${path(sure)}"/><path class="next" d="${path(next)}"/></svg>` : ''}
          ${todayX === null ? '' : `<span class="fmf-chart-today${todayX > 88 ? ' end' : ''}" data-key="today" style="left:${pct(todayX)}"><b>${esc(t('today', 'Today'))}</b></span>`}
          <div class="fmf-chart-cols" data-key="cols" role="group" aria-label="${esc(t('cash', 'Cash'))}" style="grid-template-columns:repeat(${count},minmax(0,1fr))">${list.map((point, index) => `<button type="button" data-point="${index}" data-key="${place.grain}-${esc(point.from)}" tabindex="${index === focused ? 0 : -1}" aria-label="${esc(spoken(point))}"${moves(point) ? ` aria-pressed="${isOpen(point)}"${isOpen(point) ? ' class="chosen"' : ''}` : ' class="still"'}>${bar('in', point.in_cents, point.in_expected_cents)}${bar('out', point.out_cents, point.out_expected_cents)}</button>`).join('')}</div>
          <span class="fmf-chart-dot" data-key="dot" data-dot hidden></span>
          ${hasBalance ? `<span class="fmf-chart-end${last < 0 ? ' fms-neg' : ''}${y(last) < 7 ? ' under' : ''}" data-key="end" style="top:${pct(y(last))}">${esc(axis(last, least))}</span>` : ''}
          ${hasBalance && dips && low !== count - 1 ? `<span class="fmf-chart-low" data-key="low" style="left:${pct((low + 1) / count * 100)};top:${pct(y(num(list[low].balance_cents)))}"><b>${esc(axis(num(list[low].balance_cents), least))}</b></span>` : ''}
        </div>
      </div>
      <div class="fmf-chart-days" data-key="days" aria-hidden="true" style="grid-template-columns:repeat(${count},minmax(0,1fr))">${list.map((point, index) => `<span data-key="${place.grain}-${esc(point.from)}"${index === at ? ' class="now"' : ''}>${(index - Math.max(0, at)) % every ? '' : `<b>${esc(place.grain === 'month' ? new Intl.DateTimeFormat(core.locale(), { month:'short' }).format(new Date(`${point.from}T12:00:00`)) : dateLabel(point.from, { year:false }))}</b>`}</span>`).join('')}</div>`;
    }
    /** Its movements are in the panel. */
    const isOpen = (point) => core.record?.shown(ctx) === `screen:cash:${point.from}:${point.through}`;
    const moves = (point) => num(point.in_cents) || num(point.in_expected_cents) || num(point.out_cents) || num(point.out_expected_cents);
    /** A point's figures, only the ones it has. */
    const figures = (point) => [
      ['in', t('cash_in', 'In'), point.in_cents], ['in next', t('expected_in', 'Expected in'), point.in_expected_cents], ['out', t('cash_out', 'Out'), point.out_cents, true], ['out next', t('expected_out', 'Expected out'), point.out_expected_cents, true]
    ].filter(([, , cents]) => num(cents)).map(([kind, label, cents, out]) => ({ kind, label, value:out ? minus(cents, currency()) : money(cents, currency()) }))
      .concat(point.balance_cents === null || point.balance_cents === undefined ? [] : { kind:'balance', label:t('balance', 'Balance'), value:num(point.balance_cents) < 0 ? minus(point.balance_cents, currency()) : money(point.balance_cents, currency()) });
    const spoken = (point) => `${pointLabel(point)}: ${figures(point).map((one) => `${one.label} ${one.value}`).join(', ') || t('nothing_moved', 'Nothing')}`;

    function draw(){
      if (dead) return;
      const answer = data.get(asked), error = data.error(asked);
      if (answer && arr(answer.points).length) { kept = answer; keptAs = asked; }
      drawHead();
      if (error && !answer) { point(-1); body.innerHTML = ui.state({ icon:'fa-triangle-exclamation', title:error, retry:true }); return; }
      if (!kept) { body.innerHTML = '<div class="fmf-chart-wait" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></div>'; return; }
      if (body.querySelector(':scope > :is(.fms-state,.fmf-chart-wait)')) body.replaceChildren();
      // The last answer stays, paler, until the next one is here.
      body.classList.toggle('old', keptAs !== asked);
      measure();
      ui.patch(body, plotHtml());
      ctx.changed();
    }
    function measure(){ const width = body.clientWidth - 46, count = points().length; every = width > 0 && count ? Math.max(1, Math.ceil((place.grain === 'month' ? 38 : 50) * count / width)) : 1; }
    const observer = new ResizeObserver(() => { const was = every; if (!kept) return; measure(); if (every !== was) draw(); });
    observer.observe(body);

    function ask(){ asked = question(place.grain, place.moved); focused = -1; point(-1); watch.use([asked]); draw(); }

    /** Shows what a point says; -1 puts it away. */
    function point(index){
      const at = points()[index], dot = body.querySelector('[data-dot]');
      for (const button of body.querySelectorAll('[data-point].on')) if (Number(button.dataset.point) !== index) button.classList.remove('on');
      tip.classList.toggle('on', !!at);
      if (dot) dot.hidden = !at || !has(at);
      if (!at) return;
      const column = body.querySelector(`[data-point="${index}"]`), plot = body.querySelector('[data-plot]'), known = balances();
      column.classList.add('on');
      const upper = scale(Math.min(0, ...known), Math.max(0, ...known), 3);
      dot.style.left = pct((index + 1) / points().length * 100); dot.style.top = pct(upper.at(num(at.balance_cents)) * TOP);
      ui.patch(tip, `<strong>${esc(pointLabel(at))}</strong>${figures(at).map((one) => `<span class="${esc(one.kind)}" data-key="${esc(one.kind)}"><i></i><b>${esc(one.value)}</b><small>${esc(one.label)}</small></span>`).join('')}`);
      const box = host.getBoundingClientRect(), bar = column.getBoundingClientRect(), wide = tip.offsetWidth, right = bar.right - box.left + 10;
      tip.style.left = `${Math.round(right + wide < box.width - 6 ? right : Math.max(6, bar.left - box.left - wide - 10))}px`;
      tip.style.top = `${Math.round(plot.getBoundingClientRect().top - box.top + 6)}px`;
    }
    function open(index){
      const at = points()[index];
      if (!at || !moves(at)) return;
      point(-1);
      void openItems(ctx, at);
    }

    function onClick(event){
      const target = event.target, move = target.closest('[data-move]'), grain = target.closest('[data-grain]'), column = target.closest('[data-point]');
      if (column) open(Number(column.dataset.point));
      else if (target.closest('[data-late]')) core.goList(ctx, 'in', 'overdue');
      else if (grain && grain.dataset.grain !== place.grain) { place.grain = grain.dataset.grain; place.moved = 0; ask(); }
      else if (move) { const by = Number(move.dataset.move); place.moved = by ? place.moved + by : 0; ask(); }
      else if (target.closest('[data-act="retry"]')) { body.replaceChildren(); void data.reload([asked]); }
    }
    // The panel makes the chart narrower: another week comes under a mouse that has not moved, and says nothing until it does.
    let pressed = '';
    const spot = (event) => `${Math.round(event.clientX)}|${Math.round(event.clientY)}`, onDown = (event) => { pressed = spot(event); };
    const onMove = (event) => { if (pressed && pressed !== spot(event)) { pressed = ''; onOver(event); } };
    const onOver = (event) => { if (event.pointerType === 'touch' || pressed === spot(event)) return; const column = event.target.closest?.('[data-point]'); point(column ? Number(column.dataset.point) : -1); };
    const onLeave = () => point(-1);
    const onFocus = (event) => { if (event.target.matches?.('[data-point]:focus-visible')) point(Number(event.target.dataset.point)); };
    function onKey(event){
      const column = event.target.closest?.('[data-point]');
      if (event.key === 'Escape' && tip.classList.contains('on')) { event.stopPropagation(); point(-1); return; }
      const to = column && { ArrowLeft:focused - 1, ArrowRight:focused + 1, Home:0, End:points().length - 1 }[event.key];
      if (to === undefined || to === null || !points()[to]) return;
      event.preventDefault();
      column.tabIndex = -1; focused = to;
      const next = body.querySelector(`[data-point="${to}"]`);
      next.tabIndex = 0; next.focus(); point(to);
    }
    host.addEventListener('click', onClick); host.addEventListener('keydown', onKey); host.addEventListener('focusin', onFocus);
    body.addEventListener('pointerover', onOver); body.addEventListener('pointerdown', onDown); body.addEventListener('pointermove', onMove);
    const area = ctx.area();
    area?.addEventListener('fmf:panel-opened', draw); area?.addEventListener('fmf:panel-closed', draw); body.addEventListener('pointerleave', onLeave); body.addEventListener('focusout', onLeave);
    draw();
    return {
      setActive(value){ watch.pause(!value); if (!value) point(-1); },
      refresh:() => data.reload([asked]),
      serialize:() => ({ grain:place.grain }),
      context:() => ({ cash:{ grain:place.grain, ...span(place.grain, place.moved), balance_today_cents:kept?.balance_today_cents ?? null } }),
      destroy(){ dead = true; watch.stop(); observer.disconnect(); host.removeEventListener('click', onClick); host.removeEventListener('keydown', onKey); host.removeEventListener('focusin', onFocus); body.removeEventListener('pointerover', onOver); body.removeEventListener('pointerdown', onDown); body.removeEventListener('pointermove', onMove); area?.removeEventListener('fmf:panel-opened', draw); area?.removeEventListener('fmf:panel-closed', draw); body.removeEventListener('pointerleave', onLeave); body.removeEventListener('focusout', onLeave); }
    };
  }

  // ---- The records behind a point ----------------------------------------------------------------------------

  /**
   * The panel of what moved in some days; pressing the same ones again closes it. It has an address like a record's
   * (`cash:<from>:<through>`), so Back from a record opened in it comes back to it.
   */
  async function openItems(ctx, { from, through }, { named = false } = {}){
    await core.load('record.js');
    const id = `cash:${from}:${through}`, label = pointLabel({ from, through });
    if (ctx.routed && !named) { ctx.go({ record:core.record.shown(ctx) === `screen:${id}` ? '' : id }); return null; }
    return core.record.openScreen(ctx, 'cash_items', { key:id, label, icon:'fa-right-left', params:{ from, through }, record:id });
  }

  function mountItems(host, ctx){
    const name = core.queryName('cashflow', { from:ctx.params.from, through:ctx.params.through, today:dayKey(), items:1 }), data = ctx.data;
    host.innerHTML = '<div class="fms-scroll" data-rows></div>';
    const rows = host.querySelector('[data-rows]');
    let grid = null;
    const watch = data.watch([name], draw);
    function draw(){
      const answer = data.get(name), error = data.error(name);
      if (error && !answer) { grid?.destroy(); grid = null; rows.innerHTML = ui.state({ icon:'fa-triangle-exclamation', title:error, retry:true }); return; }
      if (rows.querySelector(':scope > .fms-state')) rows.replaceChildren();
      const items = arr(answer?.items), code = clean(answer?.currency) || 'USD', said = (item) => (item.direction === 'out' ? minus(item.amount_cents, code) : money(item.amount_cents, code));
      const state = (item) => (item.late ? ui.status({ tone:'danger', label:t('state_overdue', 'Overdue') }) : item.expected ? ui.status({ tone:'muted', label:t('expected', 'Expected') }) : '');
      const next = {
        label:t('cash', 'Cash'), rows:items, loading:!answer, rowId:(item) => item.id, presorted:true, cardWidth:2000,
        rowLabel:(item) => `${nameOf(item)}, ${said(item)}`, rowClass:(item) => (clean(item.record_id) || placeOf(item) ? '' : 'fmf-still'),
        columns:[
          { id:'name', lead:true, label:t('col_what', 'What'), value:nameOf, render:(item) => ui.name(nameOf(item), esc([clean(obj(item.party).name) && clean(item.title), clean(obj(item.project).title), item.date && !item.late && ctx.params.from !== ctx.params.through ? dateNear(item.date) : ''].filter(Boolean).join(' \u00b7 ')), ui.mark(core.TYPES[core.typeOf(clean(item.record_id))]?.icon || (item.direction === 'out' ? 'fa-arrow-up' : 'fa-arrow-down'), item.late ? 'danger' : 'neutral')) },
          { id:'amount', main:true, type:'money', label:t('col_amount', 'Amount'), value:(item) => num(item.amount_cents), render:(item) => `${esc(said(item))}<small class="fmf-card-state">${state(item)}</small>` }
        ],
        groups:[{ id:'in', label:t('cash_in', 'In') }, { id:'out', label:t('cash_out', 'Out') }], groupOf:(item) => (item.direction === 'out' ? 'out' : 'in'),
        onOpen:(item) => { if (clean(item.record_id)) ctx.openRecord(item.record_id); else placeOf(item)?.(); },
        empty:{ icon:'fa-check', title:t('nothing_here', 'Nothing here') }
      };
      if (grid) grid.update(next); else grid = window.FirstMateDataGrid.create(rows, next);
    }
    const onClick = (event) => { if (event.target.closest('[data-act="retry"]')) { rows.replaceChildren(); void data.reload([name]); } };
    host.addEventListener('click', onClick);
    draw();
    return { setActive:(value) => watch.pause(!value), destroy(){ watch.stop(); grid?.destroy(); host.removeEventListener('click', onClick); } };
  }
  /**
   * Where what is no record of its own is: pay in its pay run, in Payroll; what a job still expects, on the job. A pay
   * run not made yet goes by its schedule and pay date.
   */
  function placeOf(item){
    const go = (target) => (window.Portal?.navigation?.navigate ? () => window.Portal.navigation.navigate(target, { source:'financials' }) : null);
    const project = clean(obj(item.project).id), [kind, run, day] = clean(item.id).split(':');
    if (kind === 'pay') return arr(window.Portal?.tabs?.list?.()).some((tab) => tab.id === 'payroll') ? go({ tab:'payroll', payrollRun:day ? `${run}~${day.slice(0, 10)}` : run }) : null;
    return project ? go({ project, projectTab:kind === 'planned' ? 'materials' : 'money' }) : null;
  }
  /* What a movement is called when it names nobody: its `kind`, as the server says it. */
  const KINDS = {
    customer:() => t('type_payment', 'Payment'), refund:() => t('type_refund', 'Refund'), dispute:() => t('type_dispute', 'Dispute'), bill:() => t('type_bill', 'Bill'), purchase:() => t('type_expense', 'Expense'),
    material:() => t('cash_materials', 'Materials'), payroll:() => t('cash_payroll', 'Payroll'), planned:() => t('cash_planned', 'Planned cost')
  };
  const nameOf = (item) => clean(obj(item.party).name) || clean(item.title) || KINDS[item.kind]?.() || '';

  core.openCash = openItems;
  core.defineView('cash', { mount });
  core.defineView('cash_items', { mount:mountItems });
})();
