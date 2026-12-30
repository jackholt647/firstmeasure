/* public/libraries/schedule-views/jobs.js — a row per job (docs/architecture/schedule-views.md). */
(function(){
  'use strict';
  const Views = window.FirstMateScheduleViews;
  const { esc, days } = Views;
  Views.define('jobs', {
    ranges:['2week', '6week', 'quarter'], defaultRange:'6week',
    mount(el, ctx){
      const draw = () => {
        const { from, until } = ctx.period();
        const items = ctx.source.items({ from, until });
        el.innerHTML = ctx.source.lanes().map((lane) => `<div data-lane="${esc(lane.key)}"><b>${esc(lane.name)}</b> ${items.filter((item) => item.assignees.some((who) => who.key === lane.key)).map((item) => `<button type="button" data-item="${esc(item.id)}">${esc(item.title)} ${esc(days.time(item.start))}</button>`).join(' ')}</div>`).join('');
      };
      draw();
      return { update:draw, header:() => ({ actions:[], options:[] }) };
    }
  });
})();
