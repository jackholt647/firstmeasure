/* public/libraries/apps/presentation-activity/dashboard.js
 *
 * Presentations on a dashboard (docs/architecture/dashboards.md, "The pool and scope"): the kinds pool.json declares for
 * the family `presentations`. Each is a part of the company's page (overview.js) in a tile, for the dashboard's days and
 * branch, so what it says is what the page says.
 */
(function(){
  'use strict';
  const board = window.FirstMateDashboard, core = window.FirstMatePresentationActivity;
  if (!board?.pool || !core) return;
  const { S, t } = core, { clean, obj, dayKey, addDays } = S;

  const svg = (body) => `<svg viewBox="0 0 160 84" fill="none" aria-hidden="true">${body}</svg>`;
  const box = (x, y, w, h, opacity, r = 3) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="currentColor" opacity="${opacity}"/>`;
  const rows = (lead) => svg([0, 1, 2].map((i) => `${lead(18 + i * 21)}${box(40, 18 + i * 21, 56 - i * 9, 8, .5)}${box(118, 18 + i * 21, 26, 8, .85)}`).join(''));
  const THUMBS = {
    figures:svg(`${[16, 62, 108].map((x) => `${box(x, 12, 26, 5, .35)}${box(x, 21, 34, 10, .85)}`).join('')}${[14, 24, 18, 30, 22, 27].map((h, i) => box(16 + i * 22, 74 - h, 14, h, i % 2 ? .4 : .85)).join('')}`),
    presentations:rows((y) => box(16, y - 3, 18, 13, .35)), people:rows((y) => `<circle cx="25" cy="${y + 4}" r="7" fill="currentColor" opacity=".35"/>`)
  };
  /** The dashboard's days. Without a period, or for all of time: the last 30. */
  function days(period){
    const own = typeof period === 'string' ? board.presetDays?.(period) : obj(period), to = clean(own?.through) || dayKey(), from = clean(own?.from) || addDays(to, -29);
    return { from, to };
  }
  const KINDS = {
    presentation_activity:['figures', () => t('tile_activity', 'Presentations shown'), 'fa-chalkboard-user', 8, 4, { grow:2, min:260 }],
    presentation_activity_presentations:['presentations', () => t('tile_presentations', 'Presentations that sign'), 'fa-desktop', 6, 3, { grow:1, min:240 }],
    presentation_activity_people:['people', () => t('tile_people', 'Who presents'), 'fa-user-group', 6, 3, { grow:1, min:240 }]
  };
  for (const [kind, [tile, title, icon, span, minSpan, height]] of Object.entries(KINDS)) board.pool.register(kind, {
    title, icon, span, minSpan, height, thumbnail:THUMBS[tile],
    available:() => core.allows('view'),
    mount(host, ctx){
      const question = () => ({ ...days(ctx.scope.period), branch:clean(ctx.scope.branch) });
      let asked = JSON.stringify(question());
      const make = () => core.mountView('overview', host, { orgId:clean(ctx.scope.organization) }, { params:{ widget:true, tile, question } });
      let view = make();
      return {
        update(){ const next = JSON.stringify(question()); if (next !== asked) { asked = next; view.destroy(); view = make(); } },
        destroy(){ view.destroy(); }
      };
    }
  });
})();
