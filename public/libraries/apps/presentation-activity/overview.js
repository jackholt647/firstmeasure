/* public/libraries/apps/presentation-activity/overview.js
 *
 * Every presentation of the company (GP-807): how often they are shown, what comes of it, which ones, and who shows
 * them. A presentation opens over it (one.js); a person narrows the page to theirs. In a dashboard's tile it is one part
 * of it (`params.tile`: figures, presentations or people), without the tools.
 */
(function(){
  'use strict';
  const core = window.FirstMatePresentationActivity;
  if (!core) return;
  const { S, t, ui, number, known, lasted, share, outOf } = core, { clean, obj, arr, num, esc, dateNear } = S;

  function mount(host, ctx){
    const { params, data } = ctx, tile = clean(params.tile), find = params.find || null, part = (id) => !tile || tile === id;
    host.innerHTML = `${tile ? '' : '<div data-tools></div>'}<div class="fms-scroll fmpa-scroll" data-body></div>`;
    const body = host.querySelector('[data-body]'), question = () => core.name('summary', find ? { ...find.question(), version:'' } : params.question?.() || {});
    let asked = question(), kept = null, grids = {}, drawnAs = '';
    const watch = data.watch([asked], draw);
    const ask = () => { asked = question(); watch.use([asked]); draw(); };
    const head = tile ? null : core.tools(host.querySelector('[data-tools]'), ctx, find, ask, {
      title:() => t('activity', 'Activity'), back:params.back,
      files:() => [[t('presentations', 'Presentations'), '/presentation-activity/export', 'presentations'], ...(kept?.compares ? [[t('people', 'People'), '/presentation-activity/export', 'people']] : []), [t('days', 'Days'), '/presentation-activity/export', 'days']]
    });

    /** 34 % and what it is of; with too few customers only how many. */
    const signed = (row) => (num(row.customers) ? `${known(row.signed_share) ? `<b>${esc(share(row.signed_share))}</b> ` : ''}<span class="${known(row.signed_share) ? 'fms-muted' : ''}">${esc(outOf(row.signed, row.customers))}</span>` : '\u2013');
    const columns = (lead) => [lead,
      { id:'shown', label:t('shown', 'Shown'), type:'number', main:true, min:70, priority:0, sortable:true, value:(row) => num(row.sittings), render:(row, { card }) => esc(card ? core.times(row.sittings) : number(row.sittings)) },
      { id:'typical', label:t('typical', 'Typical time'), tooltip:t('typical_tip', 'Half took less, half took more'), type:'number', min:104, priority:2, sortable:true, value:(row) => num(row.typical_ms), render:(row) => (known(row.typical_ms) ? esc(lasted(row.typical_ms)) : '\u2013') },
      { id:'signed', label:t('signed', 'Signed'), type:'number', min:124, priority:1, sortable:true, value:(row) => num(row.signed_share ?? -1), render:signed },
      { id:'value', label:t('signed_value', 'Signed value'), type:'money', min:104, priority:3, sortable:true, value:(row) => num(row.signed_cents), render:(row) => (num(row.signed_cents) ? esc(S.moneyShort(row.signed_cents)) : '\u2013') },
      { id:'last', label:t('last_shown', 'Last shown'), type:'number', min:88, priority:4, sortable:true, value:(row) => clean(row.last_day), render:(row) => esc(row.last_day ? dateNear(row.last_day) : '\u2013') }
    ];
    const detail = (row) => [known(row.typical_ms) ? lasted(row.typical_ms) : '', num(row.customers) ? t('signed_of', '{n} signed', { n:known(row.signed_share) ? share(row.signed_share) : outOf(row.signed, row.customers) }) : ''].filter(Boolean).join(' \u00b7 ');
    const sorts = {}, sorted = (id, rows) => { const by = sorts[id] || { id:'shown', dir:'desc' }, column = grids[id]?.columns.find((one) => one.id === by.id), way = by.dir === 'asc' ? 1 : -1; return column ? [...rows].sort((a, b) => { const x = column.value(a), y = column.value(b); return (typeof x === 'string' ? x.localeCompare(y) : x - y) * way; }) : rows; };
    function grid(id, options){
      const at = body.querySelector(`[data-grid="${id}"]`);
      if (!at) return;
      const more = { cardWidth:460, sort:sorts[id] || { id:'shown', dir:'desc' }, onSort(sort){ sorts[id] = sort; draw(); }, detail, rowId:(row) => row.id, rowLabel:(row) => row.name, ...options };
      grids[id] = grids[id] || {}; grids[id].columns = options.columns; more.rows = sorted(id, options.rows);
      if (grids[id].view) grids[id].view.update(more); else grids[id].view = window.FirstMateDataGrid.create(at, more);
    }
    const clear = () => { for (const one of Object.values(grids)) one.view?.destroy(); grids = {}; };

    function draw(){
      const answer = data.get(asked), error = data.error(asked);
      if (error && !answer) { clear(); drawnAs = 'error'; body.innerHTML = ui.state({ icon:'fa-triangle-exclamation', title:error, retry:true }); return; }
      if (!answer && !kept) { if (drawnAs !== 'wait') { drawnAs = 'wait'; body.innerHTML = ui.skeleton(tile ? 4 : 7, { lead:false }); } return; }
      body.classList.toggle('fmpa-waiting', !answer);
      if (!answer) return;
      kept = answer;
      head?.offer(answer.options);
      const { figures, needs } = answer, people = arr(answer.people), shows = arr(answer.presentations), empty = !num(figures.sittings) && !(part('people') && people.length);
      const shape = empty ? `empty${answer.on}` : ['page', answer.on === false ? 'off' : '', num(figures.sittings) >= needs.typical_from ? 'chart' : 'few', part('people') && answer.compares && people.length ? 'people' : ''].join(' ');
      if (shape !== drawnAs) {
        clear(); drawnAs = shape;
        body.innerHTML = empty ? core.nothing(ctx, answer) : `<div class="fmpa-in fms-enter">
          ${tile ? '' : core.stopped(ctx, answer)}
          ${part('figures') ? '<div class="fmpa-figures" data-figures></div><div class="fmpa-chart" data-chart></div>' : ''}
          ${part('presentations') ? `<section>${tile ? '' : `<h3>${esc(t('presentations', 'Presentations'))}</h3>`}<div data-grid="presentations"></div></section>` : ''}
          ${shape.includes('people') ? `<section>${tile ? '' : `<h3>${esc(t('people', 'People'))}</h3>`}<div data-grid="people"></div></section>` : ''}</div>`;
      }
      if (empty) { ctx.changed(); return; }
      if (part('figures')) {
        ui.patch(body.querySelector('[data-figures]'), core.figures(figures, answer.previous, needs));
        const chart = body.querySelector('[data-chart]');
        chart.hidden = !shape.includes('chart');
        if (!chart.hidden) core.daysChart(chart, answer);
      }
      grid('presentations', {
        label:t('presentations', 'Presentations'), rows:shows, onOpen:params.open ? (row) => row.exists && params.open(row.id) : null,
        columns:columns({ id:'name', lead:true, label:t('presentation', 'Presentation'), min:200, sortable:true, value:(row) => row.name, render:(row, { card }) => ui.name(row.name, row.archived ? esc(t('archived', 'Archived')) : '', ui.mark('fa-desktop')) })
      });
      grid('people', {
        label:t('people', 'People'), rows:people, onOpen:find ? (row) => head.set({ person:row.id }) : null, groupOf:(row) => (row.stopped ? 'stopped' : 'now'),
        groups:people.some((row) => row.stopped) ? [{ id:'now', label:t('presenting', 'Presenting') }, { id:'stopped', label:t('has_stopped', 'Stopped presenting'), tooltip:t('has_stopped_tip', 'Presented in the days just before these, and not since') }] : undefined,
        columns:columns({ id:'name', lead:true, label:t('person', 'Person'), min:200, sortable:true, value:(row) => row.name, render:(row, { card }) => ui.name(row.name, row.stopped ? esc(card ? core.counted('stopped_since', 'Last on {day}, {count} time before', 'Last on {day}, {count} times before', row.previous_sittings, { day:dateNear(row.last_day) }) : core.counted('stopped_before', '{count} time before', '{count} times before', row.previous_sittings)) : '', S.kit().avatar?.({ id:row.id, name:row.name }, 32) || ui.mark('fa-user')) })
      });
      ctx.changed();
    }
    body.addEventListener('click', async (event) => {
      if (event.target.closest('[data-act="retry"]')) { drawnAs = ''; void data.reload([asked]); }
      if (event.target.closest('[data-turn-on]') && await core.turnOn(ctx)) void data.reload(['settings']);
    });
    draw();
    return {
      setActive(on){ watch.pause(!on); if (on) { head?.paint(); if (question() !== asked) ask(); } },
      refresh:() => data.reload([asked]),
      question:() => ({ name:asked }),
      context:() => ({ screen:'presentation_activity', ...(find ? find.question() : {}) }),
      ask, destroy(){ watch.stop(); clear(); }
    };
  }
  core.defineView('overview', { mount });
})();
