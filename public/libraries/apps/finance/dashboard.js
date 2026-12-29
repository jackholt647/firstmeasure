/* public/libraries/apps/finance/dashboard.js
 *
 * Financials on a dashboard (docs/architecture/dashboards.md, "The pool and scope"): the kinds pool.json declares for the
 * family `finance`, loaded when a dashboard has one or its picker is opened. Each is one of Financials' own screens in a
 * tile, so what it shows and what can be done there are the tab's.
 */
(function(){
  'use strict';
  const pool = window.FirstMateDashboard?.pool, core = window.FirstMateFinance, app = window.FirstMateFinanceApp;
  if (!pool || !core || !app) return;
  const { t, clean } = core;

  const svg = (body) => `<svg viewBox="0 0 160 84" fill="none" aria-hidden="true">${body}</svg>`;
  const box = (x, y, w, h, opacity, r = 3) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="currentColor" opacity="${opacity}"/>`;
  const dot = (x, y, r, opacity) => `<circle cx="${x}" cy="${y}" r="${r}" fill="currentColor" opacity="${opacity}"/>`;
  const rows = (draw) => [0, 1, 2].map((i) => draw(18 + i * 21, i)).join('');
  const THUMBS = {
    list:svg(rows((y, i) => `${dot(22, y + 4, 7, .35)}${box(36, y, 52 - i * 8, 8, .5)}${box(112, y, 32, 8, .85)}`)),
    attention:svg(rows((y, i) => `${dot(22, y + 4, 6, .35)}${box(36, y, 52 - i * 9, 8, .5)}${box(112, y - 2, 32, 12, .85, 6)}`)),
    cash:svg([18, 26, 14, 32, 22, 38].map((h, i) => `${box(16 + i * 22, 50 - h, 14, h, i > 3 ? .3 : .85)}${box(16 + i * 22, 53, 14, 8 + (i % 3) * 5, i > 3 ? .15 : .4)}`).join('')),
    jobs:svg(rows((y, i) => `${box(14, y, 42, 8, .5)}${box(66, y, 78, 8, .2, 4)}${box(66, y, 62 - i * 17, 8, .85, 4)}`)),
    profit:svg(`${box(16, 14, 34, 6, .35)}${box(16, 27, 74, 14, .85, 4)}${box(16, 56, 128, 9, .2, 4)}${box(16, 56, 84, 9, .85, 4)}`)
  };

  /* kind: [the screen and what it is given, what it needs, title, icon, thumbnail, width in columns, narrowest, height, and when a company has it] */
  const KINDS = {
    finance_owed:[{ view:'in', list:'open' }, 'view', () => t('tile_owed', 'Owed to us'), 'fa-file-invoice-dollar', 'list', 4, 3, { grow:1, min:300 }],
    finance_to_pay:[{ view:'out', list:'to_pay' }, 'view', () => t('tile_to_pay', 'Bills to pay'), 'fa-money-check-dollar', 'list', 4, 3, { grow:1, min:300 }],
    finance_financing:[{ view:'in', list:'financing' }, 'view', () => t('type_financing', 'Financing'), 'fa-hand-holding-dollar', 'list', 4, 3, { grow:1, min:240 }, () => core.turnedOn('financing.offers')],
    finance_attention:[{ view:'attention' }, 'view', () => t('tile_attention', 'Financials needs attention'), 'fa-triangle-exclamation', 'attention', 4, 3, { grow:1, min:240 }],
    finance_cash:[{ view:'cash' }, 'view', () => t('tile_cash', 'Cash ahead'), 'fa-chart-column', 'cash', 8, 4, { grow:2, min:240 }],
    finance_jobs:[{ view:'jobs' }, 'view.jobs', () => t('tile_jobs', 'Profit by job'), 'fa-hammer', 'jobs', 8, 3, { grow:2, min:300 }],
    finance_project:[{ view:'profit' }, 'view', () => t('tile_project', "This job's profit"), 'fa-coins', 'profit', 4, 3, { grow:1, min:200 }]
  };
  for (const [kind, [params, needs, title, icon, thumb, span, minSpan, height, used = () => true]] of Object.entries(KINDS)) pool.register(kind, {
    title, icon, span, minSpan, height, thumbnail:THUMBS[thumb],
    available:() => core.allows(needs) && used(),
    mount(host, ctx){
      const at = () => ({ project_id:kind === 'finance_project' ? clean(ctx.scope.project) : '', branch_id:clean(ctx.scope.branch) });
      host.classList.add('fmf-tile');
      const handle = app.mountView({ root:host, orgId:clean(ctx.scope.organization), params:{ ...params, ...at(), widget:true, tile:kind } });
      return {
        update(){ handle.ctx.setScope(at()); },
        destroy(){ handle.destroy(); host.classList.remove('fmf-tile'); }
      };
    }
  });
})();
