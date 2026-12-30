/* public/libraries/schedule-views/team.js — a row per person or crew (docs/architecture/schedule-views.md). */
(function(){
  'use strict';
  const Views = window.FirstMateScheduleViews;
  const { esc, days } = Views;
  Views.define('team', {
    ranges:['day', 'week'], defaultRange:'day',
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
