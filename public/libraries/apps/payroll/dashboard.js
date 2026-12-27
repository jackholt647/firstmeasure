/* public/libraries/apps/payroll/dashboard.js
 *
 * Payroll on a dashboard (docs/architecture/dashboards.md, "The pool and scope"): the kinds pool.json declares for the
 * family `payroll`, loaded when a dashboard has one or its picker is opened. Each is one of Payroll's own screens
 * (core.js, "Views") in a tile, so what it shows and what can be done there are the tab's.
 */
(function(){
  'use strict';

  const pool = window.FirstMateDashboard?.pool, core = window.FirstMatePayrollCore;
  if (!pool || !core) return;
  const { t, obj, clean, num, allows } = core;

  const svg = (body) => `<svg viewBox="0 0 160 84" fill="none" aria-hidden="true">${body}</svg>`;
  const box = (x, y, w, h, opacity, r = 3) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="currentColor" opacity="${opacity}"/>`;
  const dot = (x, y, r, opacity) => `<circle cx="${x}" cy="${y}" r="${r}" fill="currentColor" opacity="${opacity}"/>`;
  const rows = (draw) => [0, 1, 2].map((i) => draw(18 + i * 21, i)).join('');
  const THUMBS = {
    run:svg(`${box(16, 14, 34, 6, .35)}${box(16, 27, 74, 14, .85, 4)}${[0, 1, 2, 3].map((i) => dot(21 + i * 32, 61, i ? 4 : 5.5, i ? .3 : .9) + (i < 3 ? box(30 + i * 32, 60, 15, 2, .25, 1) : '')).join('')}`),
    attention:svg(rows((y, i) => `${dot(22, y + 4, 6, .35)}${box(36, y, 52 - i * 9, 8, .5)}${box(112, y - 2, 32, 12, .85, 6)}`)),
    week:svg(rows((y, i) => `${box(12, y, 30, 8, .5)}${[0, 1, 2, 3, 4].map((day) => box(52 + day * 20, y - 3, 16, 14, (day + i) % 4 === 1 ? .85 : .25)).join('')}`)),
    people:svg(rows((y, i) => `${dot(22, y + 4, 7, .35)}${box(36, y, 50 - i * 8, 8, .5)}${box(116, y, 28, 8, .85)}`)),
    mine:svg(`${box(16, 14, 40, 6, .35)}${box(16, 27, 62, 14, .85, 4)}${[0, 1, 2, 3, 4, 5].map((i) => box(16 + i * 22, 70 - [10, 16, 12, 20, 15, 22][i], 14, [10, 16, 12, 20, 15, 22][i], i === 5 ? .85 : .3)).join('')}`)
  };

  /* kind: [the Payroll view, what it needs (one of), title, icon, thumbnail, width in columns, narrowest, height] */
  const KINDS = {
    payroll_next_run:['upcoming', ['view.runs', 'view.approvals'], () => t('tile_next_run', 'Next pay run'), 'fa-money-check-dollar', 'run', 4, 3, { grow:1, min:176 }],
    payroll_attention:['review', ['view.review'], () => t('needs_attention', 'Needs attention'), 'fa-triangle-exclamation', 'attention', 4, 3, { grow:1, min:176 }],
    payroll_timesheets:['timesheets', ['view.timesheets'], () => t('tile_timesheets', 'Timesheets to approve'), 'fa-business-time', 'week', 8, 3, { grow:2, min:220 }],
    payroll_people:['payees', ['view.payees'], () => t('tile_people', 'People owed'), 'fa-user-group', 'people', 4, 3, { grow:1, min:220 }],
    payroll_my_pay:['mine', ['view.mine'], () => t('tab_mine', 'My pay'), 'fa-wallet', 'mine', 4, 3, { grow:1, min:176 }]
  };
  for (const [kind, [view, needs, title, icon, thumb, span, minSpan, height]] of Object.entries(KINDS)) pool.register(kind, {
    title, icon, span, minSpan, height, thumbnail:THUMBS[thumb],
    available:() => needs.some((action) => allows(action)),
    ...(kind === 'payroll_attention' ? { key:(ctx) => { const total = num(obj(core.store(clean(ctx.scope.organization)).get('attention')).total); return total ? t('n_things', '{n} to look at', { n:total }) : ''; } } : {}),
    mount(host, ctx){
      host.classList.add('fmp-tile');
      const handle = window.FirstMatePayroll.mountView({ root:host, orgId:clean(ctx.scope.organization), params:{ standalone:view, widget:true, tile:kind } });
      return {
        update(){},
        destroy(){ handle.destroy(); host.classList.remove('fmp-tile'); }
      };
    }
  });
})();
