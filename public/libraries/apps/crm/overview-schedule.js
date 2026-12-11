/* public/libraries/apps/crm/overview-schedule.js
 * The overview's schedule widget (docs/architecture/crm-overview.md, "Schedule widget and scheduled actions").
 * Placeholder from overview-ui's skeleton: the overview-schedule session replaces this file with the real widget.
 */
(function(){
  'use strict';
  const overview = window.FirstMateCrmOverview;
  if (!overview?.registerWidget) return;
  const T = (key, fallback) => (L) => L(key, fallback);
  overview.registerWidget('schedule', {
    title: T('ov_w_schedule', 'Schedule'), icon: 'fa-calendar-days',
    styles: [{ id: 'timeline', label: T('ov_style_timeline', 'Timeline') }, { id: 'agenda', label: T('ov_style_agenda', 'Agenda') }],
    defaultStyle: 'timeline',
    mount(host, ctx){
      host.innerHTML = `<div class="crm-ov-empty"><i class="fas fa-calendar-days" aria-hidden="true"></i><p>${ctx.esc(ctx.L('ov_schedule_soon', 'Scheduled actions for this view will show here.'))}</p></div>`;
      return { update(){}, destroy(){ host.innerHTML = ''; } };
    }
  });
})();
